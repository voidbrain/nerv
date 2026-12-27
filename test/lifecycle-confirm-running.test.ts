import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { holdUncertainUpdate, lifecycleHeld } from './uncertain-update.ts';
import { nervUpdate } from '../src/nerv-update.ts';
import { markUpdaterFinished, markUpdaterRunning, readUpdaterStatus } from '../src/updater-status.ts';
import { updateBanner } from '../src/update-banner.ts';
import {
  applyService,
  journal,
  planService,
  command,
  serviceReceipt,
  type ServiceObservation,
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
const banner = (f: Fixture) =>
  updateBanner({ status: readUpdaterStatus(f.host.context.home), offSince: null, offer: false }, Date.now(), 'en');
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
      markUpdaterFinished(f.host.context.home, {
        outcome: 'uncertain',
        channel: 'main',
        revision: 'b'.repeat(40),
        reasons: ['Neutral reason'],
        recovery: failed.recovery!,
      });
      assert.equal(banner(f)?.tone, 'danger');
      assert.match(failed.recovery![0]!, new RegExp(`nerv update --confirm-running ${failed.fence}\\b`));
      assert.match(failed.recovery![1]!, /bootout/);

      f.host.health = healthy;
      f.calls.length = 0;
      const alive = await confirm(f, failed.fence);
      assert.equal(alive.ok, false);
      assert.match(alive.text, new RegExp(`still runs \\(pid ${process.pid}\\)`));
      assert.match(alive.text, /Try again/);
      assert.equal(banner(f)?.tone, 'danger', 'a refusal leaves the shown outcome');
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
      const shown = readUpdaterStatus(f.host.context.home)!;
      assert.equal(shown.state, 'completed');
      assert.deepEqual([shown.reasons, shown.recovery], [[], []]);
      assert.equal(banner(f)?.tone, 'ok');

      const again = await confirm(f, failed.fence);
      assert.ok(again.ok, again.text);
      assert.match(again.text, /already closed/);
      assert.deepEqual(serviceReceipt(f.host, update.digest), receipt);
    } finally {
      f.close();
    }
  },
);

/** What the service looks like from now on. */
function observing(over: Partial<ServiceObservation>) {
  return (f: Fixture) => {
    const inspect = f.host.inspect.bind(f.host);
    f.host.inspect = async () => ({ ...(await inspect()), ...over });
  };
}
/** A failed health check: `commit` is the build that answered, null when nothing did. */
function unhealthy(commit: string | null) {
  return (f: Fixture) => {
    const health = f.host.health!.bind(f.host);
    f.host.health = async (p) => ({
      ...(await health(p)),
      ok: false,
      commit,
      failures: [commit ? 'doctor returned HTTP 500' : 'no healthy answer within 90.0 s'],
    });
  };
}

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
  [
    'another database schema',
    {},
    observing({ schema: 1 }),
    /database schema is 1, expected 5.*go on with the next steps/is,
  ],
  ['a changed checkout', {}, observing({ clean: false }), /changed files.*run the same command again/is],
  [
    'a changed profile',
    {},
    observing({ profile: 'another' }),
    /configuration or keys changed.*run the same command again/is,
  ],
  [
    'an answer from a process outside the service',
    {},
    observing({ pids: [1], answer: { base: null, commit: null, nervousPid: 4343 } }),
    /pid 4343\) is not one of the service.*go on with the next steps/is,
  ],
  [
    'a NERV restarted during the checks',
    {},
    observing({ pids: [9], answer: { base: null, commit: null, nervousPid: 9 } }),
    /process changed since the health check.*Try again/s,
  ],
  ['a NERV that answers with a failure', {}, unhealthy('b'.repeat(40)), /HTTP 500.*go on with the next steps/is],
  [
    'a NERV too busy to answer',
    {},
    (f: Fixture) => {
      unhealthy(null)(f);
      observing({
        runtime: 'unknown',
        doctor: { outcome: 'busy', status: 503, ms: 1, attempts: 1, timeoutMs: 1 },
      })(f);
    },
    /busy.*Try again/s,
  ],
  ['a NERV that recovered right after the deadline', {}, unhealthy(null), /answers now.*Try again/s],
  [
    'a NERV that refuses connections while its processes are there',
    {},
    (f: Fixture) => {
      unhealthy(null)(f);
      observing({
        runtime: 'unknown',
        pids: [4242, 4243],
        doctor: { outcome: 'error', ms: 1, attempts: 1, timeoutMs: 1 },
      })(f);
    },
    /pid 4242, 4243.*starts slowly or crashes.*other pids.*next steps.*Try again/s,
  ],
  [
    'a failed process listing',
    {},
    (f: Fixture) => {
      f.host.inspect = async () => {
        throw Error('ps failed');
      };
    },
    /ps failed.*Try again/s,
  ],
  [
    'a look whose system command ran out of time',
    {},
    (f: Fixture) => {
      f.host.finalCheck = { deadlineMs: 50, intervalMs: 5 };
      const health = f.host.health!.bind(f.host);
      f.host.health = async (p) => {
        const h = await health(p);
        f.host.inspect = async () => {
          await command(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], undefined, 20);
          return assert.fail('unreachable');
        };
        return h;
      };
    },
    /timed out.*Try again/s,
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

test(
  'B-589-T02: an update that failed right after its last check is confirmed with the same full look',
  supported,
  async () => {
    const f = await running();
    try {
      const receipt = await holdUncertainUpdate(f.host, { last: 'verify:completed' });
      const { ok, text } = await confirm(f, receipt.fence);
      assert.ok(ok, text);
      assert.ok(!lifecycleHeld(f.host));
      // The next update is accepted again.
      f.setManager(false);
      const plan = await planService(f.host, 'update', 'c'.repeat(40));
      assert.deepEqual(plan.blockers, []);
      assert.equal((await applyService(f.host, plan, plan.digest)).state, 'completed');
    } finally {
      f.close();
    }
  },
);

for (const changed of ['settings', 'key'] as const)
  test(
    `B-589-T02: a changed ${changed === 'settings' ? 'setting is accepted and named, never its value' : 'base key is refused and named'}`,
    supported,
    async () => {
      const f = await running();
      try {
        const healthy = f.host.health!;
        let who = 'the updater';
        f.host.identity = async () => who;
        f.host.health = async (p) => ({ ...(await healthy(p)), ok: false, failures: ['Neutral failure'] });
        f.setManager(false);
        const plan = await planService(f.host, 'update', 'b'.repeat(40));
        await assert.rejects(applyService(f.host, plan, plan.digest), /Neutral failure/);
        const { fence } = serviceReceipt(f.host, plan.digest) as ServiceReceipt;
        f.host.health = healthy;
        who = 'another program';
        const config = join(f.host.context.home, 'config.json');
        writeFileSync(
          config,
          JSON.stringify({
            ...JSON.parse(readFileSync(config, 'utf8')),
            language: 'it',
            watch: { note: 'neutral-value' },
            'odd key\u001b[2J': 1,
            unknownNeutralKey: 1,
          }),
        );
        if (changed === 'key') writeFileSync(join(f.host.context.home, 'base-key'), 'another-neutral-key');
        const { ok, text } = await confirm(f, fence);
        assert.equal(ok, changed === 'settings', text);
        assert.doesNotMatch(text, /neutral-value|another-neutral|\u001b|unknownNeutral/);
        if (changed === 'key') assert.match(text, /base-key changed.*run the same command again/is);
        else assert.match(text, /Changed since the update began, and accepted: language, watch, 2 other settings\./);
      } finally {
        f.close();
      }
    },
  );

test('B-589-T02: two at once close the update once, and both say so', supported, async () => {
  const f = await running();
  try {
    const receipt = await holdUncertainUpdate(f.host);
    const both = await Promise.all([confirm(f, receipt.fence), confirm(f, receipt.fence)]);
    assert.deepEqual(
      both.map((r) => r.ok),
      [true, true],
    );
    assert.ok(!lifecycleHeld(f.host));
  } finally {
    f.close();
  }
});

test('B-589-T02: a confirm leaves the shown outcome of a later or another update alone', supported, async () => {
  const f = await running();
  try {
    const shown = { outcome: 'uncertain', channel: 'main', reasons: ['Neutral'], recovery: [] as string[] } as const;
    const receipt = await holdUncertainUpdate(f.host);
    markUpdaterFinished(f.host.context.home, { ...shown, reasons: ['Neutral'], revision: 'c'.repeat(40) });
    assert.ok((await confirm(f, receipt.fence)).ok);
    assert.equal(readUpdaterStatus(f.host.context.home)!.state, 'uncertain');
    await new Promise((done) => setTimeout(done, 5));
    markUpdaterFinished(f.host.context.home, {
      ...shown,
      reasons: ['Neutral'],
      revision: 'a'.repeat(40),
    });
    assert.match((await confirm(f, receipt.fence)).text, /already closed/);
    assert.equal(readUpdaterStatus(f.host.context.home)!.state, 'uncertain');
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

test('B-589-T02: an answer says when the dashboard still shows the update as running', supported, async () => {
  const f = await running();
  try {
    const receipt = await holdUncertainUpdate(f.host);
    markUpdaterRunning(f.host.context.home, { channel: 'main', revision: 'a'.repeat(40) });
    const { ok, text } = await confirm(f, receipt.fence);
    assert.ok(ok, text);
    assert.match(text, /still shows this update as running.*same command again after \d{4}-/s);
    assert.equal(readUpdaterStatus(f.host.context.home)!.state, 'running');
  } finally {
    f.close();
  }
});

test('B-589-T04: no health check gives a helpful next step, never Try again', supported, async () => {
  const f = await running();
  try {
    const receipt = await holdUncertainUpdate(f.host);
    delete f.host.health;
    f.calls.length = 0;
    const before = journalBytes(f);
    const { ok, text } = await confirm(f, receipt.fence);
    assert.equal(ok, false);
    assert.match(text, /This service has no health check\./);
    assert.match(text, /Nothing was changed\./);
    assert.match(text, /nerv nodes lifecycle-release/);
    assert.match(text, /nerv nodes lifecycle-recover/);
    assert.doesNotMatch(text, /try again/i);
    assert.equal((serviceReceipt(f.host, receipt.digest) as ServiceReceipt).state, 'uncertain');
    assert.ok(lifecycleHeld(f.host));
    assert.equal(journalBytes(f), before);
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});

test('B-589-T04: other plain errors keep Try again', supported, async () => {
  const f = await running();
  try {
    const receipt = await holdUncertainUpdate(f.host);
    f.host.health = async () => {
      throw Error('Neutral health fault');
    };
    f.calls.length = 0;
    const before = journalBytes(f);
    const { ok, text } = await confirm(f, receipt.fence);
    assert.equal(ok, false);
    assert.match(text, /Neutral health fault/);
    assert.match(text, /Nothing was changed\. Try again/);
    assert.equal((serviceReceipt(f.host, receipt.digest) as ServiceReceipt).state, 'uncertain');
    assert.ok(lifecycleHeld(f.host));
    assert.equal(journalBytes(f), before);
    assert.equal(f.calls.length, 0);
  } finally {
    f.close();
  }
});
