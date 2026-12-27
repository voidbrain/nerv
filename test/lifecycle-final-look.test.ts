import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../src/server.ts';
import { RpcFault } from '../src/rpc.ts';
import { Store } from '../src/store.ts';
import { serviceFixture } from './mac-service-fixture.ts';
import {
  applyService,
  command,
  doctorIdentity,
  planService,
  probeDoctor,
  type ServiceObservation,
} from '../src/node-lifecycle-execution.ts';

// B-589: states the platform adapters' own tests (upgrade-health, linux- and windows-service-lifecycle) do not make.
const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const unanswered: Partial<ServiceObservation> = {
  runtime: 'unknown',
  pids: [4343],
  doctor: { outcome: 'timeout', ms: 100, attempts: 1, timeoutMs: 100 },
};

for (const [what, look, says] of [
  ['a foreign registration', { ...unanswered, registration: 'foreign' }, /registration is foreign, expected owned/],
  ['a foreign definition', { ...unanswered, definition: 'foreign' }, /definition is foreign, expected owned/],
  ['another commit in the folder', { ...unanswered, revision: 'd'.repeat(40) }, /installed commit is d{40}/],
  ['a stopped service', { runtime: 'stopped' }, /runtime is stopped, expected owned/],
  ['no process id in the health check', unanswered, /runtime is unknown, expected owned/],
] as [string, Partial<ServiceObservation>, RegExp][])
  test(`B-589: ${what} is not waited for, even when only the next look is right`, supported, async () => {
    const f = serviceFixture();
    try {
      const inspect = f.host.inspect.bind(f.host),
        health = f.host.health!.bind(f.host);
      let looks: number | undefined;
      f.host.finalCheck = { deadlineMs: 500, intervalMs: 5 };
      f.host.inspect = async () => {
        const o = await inspect();
        return looks !== undefined && ++looks === 1 ? { ...o, ...look } : o;
      };
      f.host.health = async (p) => {
        const h = await health(p);
        looks = 0;
        return what.startsWith('no process id') ? h : { ...h, nervousPid: 4343 };
      };
      const plan = await planService(f.host, 'install');
      await assert.rejects(applyService(f.host, plan, plan.digest), says);
      assert.equal(looks, 1);
    } finally {
      f.close();
    }
  });

test('B-589: only a well-formed answer of the doctor can reach a message', () => {
  const pid = '1' as unknown as number;
  assert.deepEqual(
    doctorIdentity({
      base: { id: '\u001b[2Jx' },
      build: { commit: 'a'.repeat(40) + '\n' },
      processes: { nervous: pid },
    }),
    { base: null, commit: null },
  );
  assert.deepEqual(
    doctorIdentity({ base: { id: 'NERV-01' }, build: { commit: 'a'.repeat(40) }, processes: { nervous: 7 } }),
    { base: 'NERV-01', commit: 'a'.repeat(40), nervousPid: 7 },
  );
});

/** A real lifecycle command stopped at its time limit, as ps or launchctl on a busy machine. */
const timedOut = () => command(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], undefined, 20);
const unreadable = async () => {
  throw Error('The service manager result is unknown.');
};

for (const [what, failing, looksFailing, pid, says] of [
  ['a look whose command ran out of time is repeated', timedOut, 2, true, undefined],
  ['a look that always runs out of time ends within the bound', timedOut, Infinity, true, /timed out.*; asked for \d/],
  ['a look that runs out of time is final without a process id', timedOut, 1, false, /timed out/],
  ['a look that fails for another reason is final', unreadable, 1, true, /service manager result is unknown/],
] as [string, () => Promise<unknown>, number, boolean, RegExp | undefined][])
  test(`B-589-T02: ${what}`, supported, async () => {
    const f = serviceFixture();
    try {
      const inspect = f.host.inspect.bind(f.host),
        health = f.host.health!.bind(f.host);
      let looks: number | undefined;
      f.setPids([4343]);
      f.host.finalCheck = { deadlineMs: 400, intervalMs: 5 };
      f.host.inspect = async () => {
        if (looks !== undefined && ++looks <= looksFailing) await failing();
        return inspect();
      };
      f.host.health = async (p) => {
        const h = await health(p);
        looks = 0;
        return pid ? { ...h, nervousPid: 4343 } : h;
      };
      const plan = await planService(f.host, 'install');
      const applied = applyService(f.host, plan, plan.digest);
      if (says) await assert.rejects(applied, says);
      else assert.equal((await applied).state, 'completed');
      if (looksFailing === Infinity) assert.ok(looks! > 1);
      else assert.equal(looks, says ? 1 : 3);
    } finally {
      f.close();
    }
  });

test('B-589-T02: the lifecycle reads the busy answer of the real service', async () => {
  const store = new Store(':memory:');
  const doctor = async () => {
    throw new RpcFault(-32004, 'Process queue is full.');
  };
  const server = makeServer(Object.assign(store, { doctor }) as unknown as Store, 'f'.repeat(32));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as { port: number };
    const answer = await probeDoctor(port, 'f'.repeat(32), { timeoutMs: 5000, attempts: 1 });
    assert.ok(!answer.ok);
    assert.equal(answer.unanswered.status, 503);
    assert.equal(answer.unanswered.outcome, 'busy');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  }
});
