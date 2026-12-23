import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { holdUncertainUpdate, lifecycleHeld } from './uncertain-update.ts';
import { nervUpdate } from '../src/nerv-update.ts';
import {
  applyService,
  journal,
  planService,
  serviceReceipt,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';

// B-589-T02: `nerv update --confirm-running FENCE`. The platform adapters run it in their own lifecycle tests.
const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
type Fixture = ReturnType<typeof serviceFixture>;
const git = async () => assert.fail('confirming asks git nothing');
const confirm = async (f: Fixture, fence: number) => {
  const report = await nervUpdate({ host: f.host, git }, { check: false, confirmRunning: fence });
  return { ok: report.ok, text: report.lines.join('\n') };
};
const journalBytes = (f: Fixture) =>
  readFileSync(join(f.directory, '.nerv-lifecycle', 'journal.sqlite')).toString('base64');

test(
  'B-589-T02: an update that ended at verify names the command first, which closes it once NERV is healthy',
  supported,
  async () => {
    const f = await running();
    try {
      const healthy = f.host.health!;
      let who = 'the updater';
      f.host.identity = async () => who;
      f.host.health = async (p) => ({ ...(await healthy(p)), ok: false, failures: ['doctor returned HTTP 503'] });
      f.setManager(false);
      const update = await planService(f.host, 'update', 'b'.repeat(40));
      await assert.rejects(applyService(f.host, update, update.digest), /doctor returned HTTP 503/);
      const failed = serviceReceipt(f.host, update.digest) as ServiceReceipt;
      assert.match(failed.recovery![0]!, new RegExp(`nerv update --confirm-running ${failed.fence}\\b`));
      assert.match(failed.recovery![1]!, /bootout/);

      f.host.health = healthy;
      f.calls.length = 0;
      const alive = await confirm(f, failed.fence);
      assert.equal(alive.ok, false);
      assert.match(alive.text, new RegExp(`still runs \\(pid ${process.pid}\\)`));
      who = 'another program with its pid';
      const done = await confirm(f, failed.fence);
      assert.ok(done.ok, done.text);
      assert.match(done.text, /bbbbbbb/);
      const receipt = serviceReceipt(f.host, update.digest) as ServiceReceipt;
      assert.equal(receipt.state, 'completed');
      assert.equal(receipt.health?.ok, false, 'the check that failed stays in the receipt');
      assert.equal(receipt.confirmed?.health.ok, true);
      assert.ok(Date.parse(receipt.confirmed!.at));
      assert.ok(!lifecycleHeld(f.host));
      assert.deepEqual(f.calls, []);
      assert.equal((await confirm(f, failed.fence)).ok, false, 'a closed update is not confirmed again');
    } finally {
      f.close();
    }
  },
);

for (const [what, hold, change, says] of [
  ['a stop', { action: 'stop' }, undefined, /No uncertain update holds fence/],
  ['a start', { action: 'start' }, undefined, /No uncertain update holds fence/],
  ['an update still running', { state: 'running' }, undefined, /No uncertain update holds fence/],
  ['an update that ended before verify', { last: 'start:started' }, undefined, /did not end at its last check/],
  [
    'an updater whose identity cannot be read',
    { pid: process.pid },
    (f: Fixture) => (f.host.identity = async () => undefined),
    /still runs/,
  ],
  [
    'an unhealthy NERV',
    {},
    (f: Fixture) => {
      const health = f.host.health!.bind(f.host);
      f.host.health = async (p) => ({
        ...(await health(p)),
        ok: false,
        failures: ['brain process did not answer ping'],
      });
    },
    /brain process did not answer ping/,
  ],
  [
    'a health check without a process id',
    {},
    (f: Fixture) => {
      const health = f.host.health!.bind(f.host);
      f.host.health = async (p) => {
        const { nervousPid: _pid, ...rest } = await health(p);
        return rest;
      };
    },
    /process id/,
  ],
  ['a stopped service', {}, (f: Fixture) => f.setManager(false), /runtime is stopped, expected owned/],
  [
    'another commit in the folder',
    {},
    (f: Fixture) => {
      const inspect = f.host.inspect.bind(f.host);
      f.host.inspect = async () => ({ ...(await inspect()), revision: 'd'.repeat(40) });
    },
    /installed commit is d{40}/,
  ],
] as [string, Parameters<typeof holdUncertainUpdate>[1], ((f: Fixture) => void) | undefined, RegExp][])
  test(`B-589-T02: ${what} is refused and nothing changes`, supported, async () => {
    const f = await running();
    try {
      const receipt = await holdUncertainUpdate(f.host, hold);
      change?.(f);
      f.calls.length = 0;
      const before = journalBytes(f);
      const { ok, text } = await confirm(f, receipt.fence);
      assert.equal(ok, false);
      assert.match(text, says);
      assert.match(text, /othing was changed/);
      assert.equal(journalBytes(f), before);
      assert.deepEqual(f.calls, []);
    } finally {
      f.close();
    }
  });

test('B-589-T02: another fence, or a receipt that changed during the checks, is refused', supported, async () => {
  const f = await running();
  try {
    assert.match((await confirm(f, 1)).text, /No uncertain update holds fence 1/);
    const receipt = await holdUncertainUpdate(f.host);
    assert.match((await confirm(f, receipt.fence + 1)).text, /No uncertain update holds fence/);
    const health = f.host.health!.bind(f.host);
    f.host.health = async (p) => {
      const db = journal(f.host.context, true)!;
      db.prepare("UPDATE operations SET receipt=json_set(receipt,'$.nonce',?) WHERE digest=?").run(
        'b'.repeat(32),
        receipt.digest,
      );
      db.close();
      return health(p);
    };
    const { ok, text } = await confirm(f, receipt.fence);
    assert.equal(ok, false);
    assert.match(text, /changed during the checks/);
    assert.equal((serviceReceipt(f.host, receipt.digest) as ServiceReceipt).state, 'uncertain');
    assert.ok(lifecycleHeld(f.host));
  } finally {
    f.close();
  }
});

test('B-589-T02: an update that ended before verify does not name the command', supported, async () => {
  const f = await running();
  try {
    f.setManager(false);
    f.setBeforeCommand((step) => {
      if (step === 'build') throw Error('Neutral build failure');
    });
    const plan = await planService(f.host, 'update', 'b'.repeat(40));
    await assert.rejects(applyService(f.host, plan, plan.digest), /Neutral build failure/);
    const { recovery } = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
    assert.doesNotMatch(recovery!.join('\n'), /--confirm-running/);
  } finally {
    f.close();
  }
});

/** An installed, running service whose health check names its process. */
async function running(): Promise<Fixture> {
  const f = serviceFixture();
  const health = f.host.health!.bind(f.host);
  f.host.health = async (p) => ({ ...(await health(p)), nervousPid: 4343 });
  f.setPids([4343]);
  // The fixture's observation carries no doctor answer: the process is found in the service's own tree.
  const plan = await planService(f.host, 'install');
  await applyService(f.host, plan, plan.digest);
  return f;
}
