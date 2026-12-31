// B-589-T03, B-555-T05 (owner, 2026-12-31: "yes, only in those two cases"): while an update is held, NERV starts again
// by itself only on the version that passed its health check, or on the old one when nothing was changed yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  assertServiceStartup,
  planService,
  serviceReceipt,
  type ServicePlan,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const NEXT = 'b'.repeat(40);
type Fixture = ReturnType<typeof serviceFixture>;
/** A process that has ended. */
const GONE = spawnSync(process.execPath, ['-e', '']).pid;

/** A stopped service, whose own start is recognised as the real adapters do: checkout, profile and revision. */
async function world(run: (f: Fixture) => Promise<void>): Promise<void> {
  const f = serviceFixture();
  try {
    f.host.finalCheck = { deadlineMs: 0, intervalMs: 1 };
    f.host.authorizedStart = async (p: ServicePlan) => {
      const o = await f.host.inspect();
      return o.clean && o.profile === p.before.profile && o.revision === (p.nextRevision ?? p.before.revision);
    };
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    const stop = await planService(f.host, 'stop');
    await applyService(f.host, stop, stop.digest);
    await run(f);
  } finally {
    f.close();
  }
}
/** Rewrites the receipt that holds the service, and its owner row, for as long as `check` runs. */
async function held(f: Fixture, change: (r: ServiceReceipt) => void, check: () => Promise<void>): Promise<void> {
  const db = new DatabaseSync(join(f.directory, '.nerv-lifecycle/journal.sqlite'));
  const { digest } = db.prepare('SELECT digest FROM resource WHERE id=1').get() as { digest: string };
  const { receipt } = db.prepare('SELECT receipt FROM operations WHERE digest=?').get(digest) as { receipt: string };
  const write = (r: ServiceReceipt) => {
    db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(r), digest);
    db.prepare('UPDATE resource SET pid=? WHERE id=1').run(r.pid);
  };
  const changed = JSON.parse(receipt) as ServiceReceipt;
  change(changed);
  write(changed);
  try {
    await check();
  } finally {
    write(JSON.parse(receipt) as ServiceReceipt);
    db.close();
  }
}
const dead = (r: ServiceReceipt) => void (r.pid = GONE);
const start = (f: Fixture, managed = true) => assertServiceStartup(f.host, managed);
const schema = (f: Fixture, version: number) => {
  const db = new DatabaseSync(join(f.host.context.home, 'nerv.sqlite'));
  db.exec(`PRAGMA user_version=${version}`);
  db.close();
};

test('the version that passed its health check starts again, and nothing else does', supported, () =>
  world(async (f) => {
    const plan = await planService(f.host, 'update', NEXT);
    // The health check passes, then NERV is gone before the last look.
    const health = f.host.health!;
    f.host.health = async (p) => {
      const said = await health(p);
      writeFileSync(join(f.directory, 'manager.json'), 'false');
      return said;
    };
    await assert.rejects(applyService(f.host, plan, plan.digest), /Final service state/);
    const receipt = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
    assert.equal(receipt.state, 'uncertain');
    assert.equal(receipt.health?.ok, true);

    assert.deepEqual(await start(f), { version: 'checked', fence: receipt.fence });
    await held(
      f,
      (r) => void (r.state = 'running'),
      async () => void (await start(f)),
    );

    await assert.rejects(start(f, false), /unresolved/, 'by hand');
    await held(
      f,
      (r) => void (r.health!.ok = false),
      () => assert.rejects(start(f), /unresolved/),
    );
    await held(
      f,
      (r) => void delete r.health,
      () => assert.rejects(start(f), /unresolved/),
    );
    await held(
      f,
      (r) => void (r.health!.commit = 'c'.repeat(40)),
      () => assert.rejects(start(f), /unresolved/),
    );
    await held(
      f,
      (r) => void (r.steps = [...r.steps.slice(0, -1), 'build:completed']),
      () => assert.rejects(start(f), /unresolved/),
    );
    schema(f, 6);
    await assert.rejects(start(f), /not authorized/, 'another database layout');
    schema(f, 5);
    writeFileSync(join(f.directory, 'source/REVISION'), 'c'.repeat(40));
    await assert.rejects(start(f), /not authorized/, 'another version');
    writeFileSync(join(f.directory, 'source/REVISION'), NEXT);
    f.controls.clean = false;
    await assert.rejects(start(f), /not authorized/, 'changed files');
    f.controls.clean = true;
    writeFileSync(join(f.host.context.home, 'config.json'), '{"base":{"id":"BASE-01","name":"Changed"}}');
    await assert.rejects(start(f), /not authorized/, 'changed settings');
  }),
);

test(
  'an update that ended before it changed anything lets the old version start; from the checkout on it does not',
  supported,
  () =>
    world(async (f) => {
      const seen: string[] = [];
      let wrong: unknown;
      const look = async (step: string) => {
        if (step === 'fetch') {
          await assert.rejects(start(f), /unresolved/, 'its updater still runs');
          await held(f, dead, async () => {
            const { fence } = (await start(f))!;
            assert.deepEqual(await start(f), { version: 'before', fence });
            await assert.rejects(start(f, false), /unresolved/, 'by hand');
            schema(f, 6);
            await assert.rejects(start(f), /not authorized/, 'another database layout');
            schema(f, 5);
          });
        } else if (['checkout', 'dependencies', 'build'].includes(step))
          await held(f, dead, () => assert.rejects(start(f), /unresolved/));
        else return;
        seen.push(step);
      };
      f.setBeforeCommand((step) => look(step).catch((e: unknown) => void (wrong ??= e)));
      const plan = await planService(f.host, 'update', NEXT);
      assert.equal((await applyService(f.host, plan, plan.digest)).state, 'completed');
      if (wrong) throw wrong;
      assert.deepEqual(seen, ['fetch', 'checkout', 'dependencies', 'build']);
      assert.equal(await start(f), undefined, 'nothing is held');
    }),
);
